
pipeline {
    agent any

    options {
        timeout(time: 30, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '5'))
        timestamps()
        disableConcurrentBuilds()
    }

    stages {
        stage('Checkout Node Service') {
            steps {
                checkout scm
                echo 'Node repository checkout successful.'
            }
        }

        stage('Check Node and NPM') {
            steps {
                bat '''
                    @echo off

                    where node
                    if errorlevel 1 exit /b 1

                    where npm
                    if errorlevel 1 exit /b 1

                    node --version
                    npm --version
                '''
            }
        }

        stage('Install Dependencies') {
            steps {
                bat '''
                    @echo off

                    if not exist package.json (
                        echo ERROR: package.json missing.
                        exit /b 1
                    )

                    if not exist package-lock.json (
                        echo ERROR: package-lock.json missing.
                        exit /b 1
                    )

                    call npm ci
                    if errorlevel 1 exit /b 1
                '''
            }
        }

        stage('Build Node Service') {
            steps {
                bat '''
                    @echo off

                    call npm run build
                    if errorlevel 1 exit /b 1
                '''
            }
        }

        stage('TypeScript Validation') {
            steps {
                bat '''
                    @echo off

                    call npm run typecheck --if-present
                    if errorlevel 1 exit /b 1
                '''
            }
        }

        stage('Deploy Node Service to Render') {
            steps {
                withCredentials([
                    string(
                        credentialsId: 'render-node-hook',
                        variable: 'HOOK'
                    )
                ]) {
                    bat '''
                        @echo off

                        curl.exe --fail --silent --show-error ^
                            --max-time 30 ^
                            --request POST "%HOOK%"

                        if errorlevel 1 exit /b 1

                        echo Node deployment triggered successfully.
                    '''
                }
            }
        }
    }

    post {
        success {
            echo 'UTANEXA NODE CHAT: BUILD AND DEPLOY TRIGGERED SUCCESSFULLY'
        }

        failure {
            echo 'UTANEXA NODE CHAT: PIPELINE FAILED. Check Console Output.'
        }

        always {
            echo 'Node pipeline execution completed.'
        }
    }
}
